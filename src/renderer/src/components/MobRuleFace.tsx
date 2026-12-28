/**
 * A monster card's Settings face (user, 2026-12-02): this monster's row of the
 * monster rules, in the list it is saved for. The same row the settings
 * screen's Monster Rules edits, with the same dropdown and the same fields
 * (`TreatSelect`, `MobRuleFighting`), written as it changes.
 *
 * A list that has no row for the monster shows the row that holds beneath it,
 * and the first change copies that row into the list, as Override does on the
 * settings screen. See `mudengine-ui` › `parts/cards.md`.
 */
import { useState } from 'react';

import MobRuleFighting from './MobRuleFighting';
import TreatSelect from './TreatSelect';
import type { MonsterRuleState } from '../hooks/useMonsterRule';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { SOURCE_WORD, TREATMENT_NAME } from '../lib/mobRuleWords';
import {
  isBanded,
  MOB_RULE_SCOPES,
  rowBeneath,
  rowsKeyOf,
  treated,
  type MobRule,
  type MobRuleScope,
  type MonsterRuleRows
} from '@shared/mobRules';
import { mobKey } from '@shared/world';

/** Each list a rule may be saved in, narrowest first, as the face names them. */
const SCOPE_WORD: Record<MobRuleScope, () => string> = {
  character: () => t('cards.reference.mob.rule.scope.character'),
  realm: () => t('cards.reference.mob.rule.scope.realm'),
  global: () => t('cards.reference.mob.rule.scope.global')
};
const SCOPES: readonly MobRuleScope[] = [...MOB_RULE_SCOPES].reverse();

/** The narrowest list that names the monster, which is the row in force; the character's where none does. */
function scopeInForce(rows: MonsterRuleRows): MobRuleScope {
  return SCOPES.find((scope) => rows[rowsKeyOf(scope)] !== null) ?? 'character';
}

export default function MobRuleFace({
  mob,
  rule
}: {
  /** The monster, by the name the world data gives it. */
  mob: string;
  rule: MonsterRuleState;
}): React.JSX.Element {
  const { rows, refused, weapons, write } = rule;
  const [picked, setPicked] = useState<MobRuleScope | null>(null);
  if (rows == null) {
    return <p className="quiet-note mob-rule-face">{t('cards.reference.mob.rule.loading')}</p>;
  }
  const scope = picked ?? scopeInForce(rows);
  const own = rows[rowsKeyOf(scope)];
  const beneath = rowBeneath(rows, scope);
  const key = mobKey(mob);
  // What the list would hold if a change were made now: its own row, or a copy of the one beneath.
  const shown: MobRule =
    own ?? (beneath === null ? { mob: key, treat: 'default' } : { ...beneath.row, mob: key });

  return (
    <div className="settings-form settings-mob-rules mob-rule-face" data-scope={scope}>
      <div aria-label={t('cards.reference.mob.rule.scopeLabel')} className="crumbs" role="tablist">
        {SCOPES.map((each) => (
          <button
            aria-selected={scope === each}
            className="crumb"
            data-active={scope === each ? 'true' : 'false'}
            data-scope={each}
            key={each}
            onClick={() => setPicked(each)}
            onMouseDown={keepFocus}
            role="tab"
            type="button"
          >
            {SCOPE_WORD[each]()}
            {rows[rowsKeyOf(each)] !== null && <span className="face-dot" />}
          </button>
        ))}
      </div>

      <TreatSelect
        ariaLabel={t('cards.reference.mob.rule.treatAria', { mob })}
        name="mob-face-treat"
        onChange={(treat) => write(scope, treated(shown, treat))}
        value={shown.treat}
      />
      {isBanded(shown) && (
        <MobRuleFighting
          attacks={[]}
          name="mob-face"
          number={1}
          onChange={(row) => write(scope, row)}
          row={shown}
          weapons={weapons}
        />
      )}

      <p className="mob-rule-foot">
        <span className="quiet-note">
          {own === null
            ? beneath === null
              ? t('cards.reference.mob.rule.none')
              : t('cards.reference.mob.rule.inherited', {
                  source: SOURCE_WORD[beneath.source](),
                  treat: TREATMENT_NAME[beneath.row.treat]()
                })
            : beneath === null
              ? t('cards.reference.mob.rule.own')
              : t('cards.reference.mob.rule.replaces', {
                  source: SOURCE_WORD[beneath.source](),
                  treat: TREATMENT_NAME[beneath.row.treat]()
                })}
        </span>
        {own !== null && (
          <button
            className="quiet mob-rule-remove"
            onClick={() => write(scope, null)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.reference.mob.rule.remove')}
          </button>
        )}
      </p>
      {refused !== null && <p className="settings-warn">{refused}</p>}
    </div>
  );
}

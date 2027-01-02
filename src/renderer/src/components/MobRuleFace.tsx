/**
 * A monster card's Settings face (user, 2026-12-02): this monster's row of the
 * monster rules, in the list it is saved for. The same row the settings
 * screen's Monster Rules edits, with the same dropdown and the same fields
 * (`TreatSelect`, `MobRuleFighting`), written as it changes.
 *
 * Each list shows its rule as a mark, MegaMUD's own beside them. A list with
 * no row for the monster shows the row that holds beneath it, dimmed, and the
 * first change copies that row in, as Override does on the settings screen. See `mudengine-ui` › `parts/cards.md`.
 */
import { useState } from 'react';

import Icon from './Icon';
import MobRuleFighting from './MobRuleFighting';
import TreatmentGlyph from './TreatmentGlyph';
import TreatSelect from './TreatSelect';
import type { MonsterRuleState } from '../hooks/useMonsterRule';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { SOURCE_WORD, TREATMENT_NAME, TREATMENT_TONE } from '../lib/mobRuleWords';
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
/** The same lists in a word, as the tabs show them. */
const SCOPE_SHORT: Record<MobRuleScope, () => string> = {
  character: () => t('cards.reference.mob.rule.short.character'),
  realm: () => t('cards.reference.mob.rule.short.realm'),
  global: () => t('cards.reference.mob.rule.short.global')
};
const SCOPES: readonly MobRuleScope[] = [...MOB_RULE_SCOPES].reverse();

/** The narrowest list that names the monster, which is the row in force; the character's where none does. */
function scopeInForce(rows: MonsterRuleRows): MobRuleScope {
  return SCOPES.find((scope) => rows[rowsKeyOf(scope)] !== null) ?? 'character';
}

/** What one list says of the monster, in words, for the tooltip and a screen reader. */
function listSays(list: string, row: MobRule | null): string {
  return row === null
    ? t('cards.reference.mob.rule.listNone', { list })
    : t('cards.reference.mob.rule.listSays', { list, treat: TREATMENT_NAME[row.treat]() });
}

/** A list's rule as its mark alone. */
function RuleMark({ row }: { row: MobRule }): React.JSX.Element {
  return (
    <span aria-hidden="true" className="select-mark" data-tone={TREATMENT_TONE[row.treat]}>
      <TreatmentGlyph treat={row.treat} />
    </span>
  );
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
  const inForce = scopeInForce(rows);
  const scope = picked ?? inForce;
  const own = rows[rowsKeyOf(scope)];
  const beneath = rowBeneath(rows, scope);
  const key = mobKey(mob);
  // What the list would hold if a change were made now: its own row, or a copy of the one beneath.
  const shown: MobRule =
    own ?? (beneath === null ? { mob: key, treat: 'default' } : { ...beneath.row, mob: key });

  return (
    <div
      className="settings-form settings-mob-rules mob-rule-face"
      data-inherited={own === null ? '' : undefined}
      data-scope={scope}
    >
      <div className="mob-rule-lists">
        <div
          aria-label={t('cards.reference.mob.rule.scopeLabel')}
          className="crumbs"
          role="tablist"
        >
          {SCOPES.map((each) => {
            const held = rows[rowsKeyOf(each)];
            const says = listSays(SCOPE_WORD[each](), held);
            return (
              <button
                aria-label={says}
                aria-selected={scope === each}
                className="crumb"
                data-active={scope === each ? 'true' : 'false'}
                data-replaced={held !== null && each !== inForce ? '' : undefined}
                data-scope={each}
                key={each}
                onClick={() => setPicked(each)}
                onMouseDown={keepFocus}
                role="tab"
                title={says}
                type="button"
              >
                {SCOPE_SHORT[each]()}
                {held !== null && <RuleMark row={held} />}
              </button>
            );
          })}
        </div>
        {rows.megamud !== null && (
          <span
            className="mob-rule-source"
            data-replaced={rows[rowsKeyOf(inForce)] === null ? undefined : ''}
            title={listSays(SOURCE_WORD.megamud(), rows.megamud)}
          >
            {SOURCE_WORD.megamud()}
            <RuleMark row={rows.megamud} />
          </span>
        )}
        {own !== null && (
          <button
            aria-label={t('cards.reference.mob.rule.remove')}
            className="quiet mob-rule-remove"
            onClick={() => write(scope, null)}
            onMouseDown={keepFocus}
            title={t('cards.reference.mob.rule.remove')}
            type="button"
          >
            <Icon name="trash" />
          </button>
        )}
      </div>

      <div className="mob-rule-flow">
        <TreatSelect
          ariaLabel={t('cards.reference.mob.rule.treatAria', { mob })}
          name="mob-face-treat"
          onChange={(treat) => write(scope, treated(shown, treat))}
          value={shown.treat}
        />
        {isBanded(shown) && (
          <MobRuleFighting
            attacks={[]}
            key={`${scope} ${key}`}
            name="mob-face"
            number={1}
            onChange={(row) => write(scope, row)}
            row={shown}
            weapons={weapons}
          />
        )}
      </div>
      {refused !== null && <p className="settings-warn">{refused}</p>}
    </div>
  );
}

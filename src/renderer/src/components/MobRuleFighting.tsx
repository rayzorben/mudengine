/**
 * How a banded monster rule fights its monster (todo 816, 818): a tile for
 * each setting the rule has, and a plus that opens the ones it does not (Ray,
 * 2027-01-02). Drawn on a row of the settings form's monster list and on the
 * monster card's Settings face, so one rule has one set of fields.
 *
 * A setting just added holds no value yet, and the row cannot say so, so it
 * is kept here until it is removed; the same keeps a field being cleared and
 * typed again on screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { fieldHintId } from './FormField';
import Icon from './Icon';
import MobRuleMenu from './MobRuleMenu';
import MobRulePart from './MobRulePart';
import MobRuleValue, { type MobRuleValueProps } from './MobRuleValue';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  hasSetting,
  isFlag,
  MOB_RULE_SETTING,
  MOB_RULE_SETTINGS,
  withoutSetting,
  type MobRuleSetting
} from '../lib/mobRuleSettings';
import type { BandedRule } from '@shared/mobRules';

export default function MobRuleFighting(
  props: Omit<MobRuleValueProps, 'setting'>
): React.JSX.Element {
  const { row, name, number, onChange } = props;
  const [kept, setKept] = useState<readonly MobRuleSetting[]>([]);
  const [menu, setMenu] = useState(false);
  const tiles = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  /** What takes the caret once it is drawn: a tile just added, or the plus after a removal by key. */
  const caretTo = useRef<MobRuleSetting | 'plus' | null>(null);

  /** The row as last drawn, and whether the next one is this component's own edit. */
  const before = useRef(row);
  const mine = useRef(false);
  const edit = (next: BandedRule): void => {
    mine.current = true;
    onChange(next);
  };
  const keep = (setting: MobRuleSetting): void => {
    if (!kept.includes(setting)) setKept([...kept, setting]);
  };

  // A setting taken off from outside (Remove rule, an undo) takes its tile with it.
  useEffect(() => {
    const was = before.current;
    before.current = row;
    if (mine.current) {
      mine.current = false;
      return;
    }
    setKept((held) => {
      const left = held.filter((each) => hasSetting(row, each) || !hasSetting(was, each));
      return left.length === held.length ? held : left;
    });
  }, [row]);

  const drawn = MOB_RULE_SETTINGS.filter(
    (setting) => kept.includes(setting) || hasSetting(row, setting)
  );
  const rest = MOB_RULE_SETTINGS.filter((setting) => !drawn.includes(setting));

  useEffect(() => {
    const to = caretTo.current;
    if (to === null) return;
    const target =
      to === 'plus'
        ? plus.current
        : tiles.current?.querySelector<HTMLElement>(`[data-rule-setting="${to}"] input`);
    caretTo.current = null;
    target?.focus();
  });

  const closeMenu = useCallback(() => {
    setMenu(false);
    plus.current?.focus({ preventScroll: true });
  }, []);

  const add = (setting: MobRuleSetting): void => {
    setMenu(false);
    // A switch has nothing to type, so the caret goes back where the menu was opened from.
    caretTo.current = isFlag(setting) ? 'plus' : setting;
    if (isFlag(setting)) edit({ ...row, [setting]: true });
    else keep(setting);
  };
  const drop = (setting: MobRuleSetting, byKey: boolean): void => {
    if (byKey) caretTo.current = 'plus';
    setKept(kept.filter((each) => each !== setting));
    if (hasSetting(row, setting)) edit(withoutSetting(row, setting));
  };

  return (
    <div className="mob-rule-tiles" ref={tiles}>
      {drawn.map((setting) => {
        const face = MOB_RULE_SETTING[setting];
        const hintId = fieldHintId(`${name}-${setting}`);
        const remove = (
          <button
            aria-describedby={isFlag(setting) ? hintId : undefined}
            aria-label={t('settings.combat.mobRuleDropSetting', { setting: face.name() })}
            className="quiet mob-rule-drop"
            // A press by key has no click count, and its caret would be left nowhere.
            onClick={(event) => drop(setting, event.detail === 0)}
            onMouseDown={keepFocus}
            type="button"
          >
            <Icon name="close" size={12} />
          </button>
        );
        return (
          <span className="mob-rule-tile" data-rule-setting={setting} key={setting}>
            {isFlag(setting) ? (
              <MobRulePart hint={face.hint()} hintId={hintId} part="flag">
                <Icon name={face.icon} size={15} />
                <span>{face.name()}</span>
                {remove}
              </MobRulePart>
            ) : (
              <>
                <MobRuleValue
                  {...props}
                  onChange={(next) => {
                    keep(setting);
                    edit(next);
                  }}
                  setting={setting}
                />
                {remove}
              </>
            )}
          </span>
        );
      })}
      {rest.length > 0 && (
        <button
          aria-expanded={menu}
          aria-haspopup="menu"
          aria-label={t('settings.combat.mobRuleAddSettingAria', { number })}
          className="quiet mob-rule-add"
          name={`${name}-add`}
          onClick={() => setMenu(!menu)}
          ref={plus}
          title={t('settings.combat.mobRuleAddSetting')}
          type="button"
        >
          <Icon name="plus" size={15} />
        </button>
      )}
      {menu && plus.current !== null && (
        <MobRuleMenu at={plus.current} onDismiss={closeMenu} onPick={add} settings={rest} />
      )}
    </div>
  );
}

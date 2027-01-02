/** The settings a monster rule does not have yet, each with what it does; picking one adds its tile. */
import Icon from './Icon';
import Popup from './Popup';
import { t } from '../lib/i18n';
import { MOB_RULE_SETTING, type MobRuleSetting } from '../lib/mobRuleSettings';

export default function MobRuleMenu({
  at,
  settings,
  onPick,
  onDismiss
}: {
  at: HTMLElement;
  settings: readonly MobRuleSetting[];
  onPick(setting: MobRuleSetting): void;
  onDismiss(): void;
}): React.JSX.Element {
  return (
    <Popup
      align="start"
      at={at}
      className="popup-menu mob-rule-menu"
      label={t('settings.combat.mobRuleAddSetting')}
      onDismiss={onDismiss}
      role="menu"
    >
      {settings.map((setting) => {
        const face = MOB_RULE_SETTING[setting];
        return (
          <button
            className="entry"
            data-rule-setting={setting}
            key={setting}
            onClick={() => onPick(setting)}
            role="menuitem"
            type="button"
          >
            <Icon name={face.icon} />
            <span className="select-label">{face.name()}</span>
            <span className="entry-help">{face.hint()}</span>
          </button>
        );
      })}
    </Popup>
  );
}

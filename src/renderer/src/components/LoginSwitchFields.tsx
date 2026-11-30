import { CheckField, NumberField } from './FormField';
import { t } from '../lib/i18n';

/** Whether and how the client logs a character in, and when it asks first. */
export interface LoginSwitches {
  autoLogin: boolean;
  learnLogin: boolean;
  /** As typed; the model reads a blank as the default, never as 0, which never asks. */
  lowLives: string;
}

export interface LoginSwitchFieldsProps {
  value: LoginSwitches;
  onChange(patch: Partial<LoginSwitches>): void;
}

/**
 * Log In Automatically, Remember Login Answers and the lives at which the
 * client asks before any login (todo 07), Connect on Start included. The top
 * of the Login section, above the menus they answer.
 */
export default function LoginSwitchFields({
  value,
  onChange
}: LoginSwitchFieldsProps): React.JSX.Element {
  // Two rows: the lives start their own, under the first switch.
  return (
    <>
      <div className="settings-inline">
        <CheckField
          checked={value.autoLogin}
          hint={t('settings.profile.autoLoginHint')}
          label={t('settings.profile.autoLoginLabel')}
          name="auto-login"
          setting="profile.login.enabled"
          onChange={(checked) => onChange({ autoLogin: checked })}
        />
        <CheckField
          checked={value.learnLogin}
          hint={t('settings.profile.learnLoginHint')}
          label={t('settings.profile.learnLoginLabel')}
          name="learn-login"
          setting="profile.login.learn"
          onChange={(checked) => onChange({ learnLogin: checked })}
        />
      </div>
      <div className="settings-inline">
        <NumberField
          hint={t('settings.profile.lowLivesHint')}
          label={t('settings.profile.lowLivesLabel')}
          name="low-lives"
          setting="profile.lowLives"
          unit="lives"
          onChange={(typed) => onChange({ lowLives: typed })}
          value={value.lowLives}
        />
      </div>
    </>
  );
}

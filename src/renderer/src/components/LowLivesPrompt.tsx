import AskPrompt from './AskPrompt';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { LowLivesAsk } from '@shared/ipc';
import type { LowLivesAnswer } from '@shared/lives';

export interface LowLivesPromptProps {
  /** The lives the client last read and the floor they are at. Null while nothing is asked. */
  ask: LowLivesAsk | null;
  characterName: string;
  onAnswer(answer: LowLivesAnswer): void;
}

/**
 * A character is down to its last few lives with automation on, and the
 * client did not log it in (todo 07). The warning is the largest thing on the
 * dialog; the filled button turns automation off and logs in, which stops
 * extensions too, since everything automated goes through the one command
 * queue.
 *
 * **Stay Offline has the caret and Escape**, as Keep does on `ResetPrompt`:
 * this opens unasked on a reconnect, and a key pressed to make it go away
 * must not log anybody in.
 */
export default function LowLivesPrompt({
  ask,
  characterName,
  onAnswer
}: LowLivesPromptProps): React.JSX.Element | null {
  if (ask === null) return null;
  const params = { name: characterName, count: ask.lives };

  return (
    <AskPrompt
      actions={
        <>
          <button onClick={() => onAnswer('log-in')} onMouseDown={keepFocus} type="button">
            {t('lowLives.logIn')}
          </button>
          <button
            className="primary"
            onClick={() => onAnswer('switch-off')}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('lowLives.switchOff')}
          </button>
        </>
      }
      className="low-lives-prompt"
      id="low-lives"
      onStay={() => onAnswer('stay')}
      question={ask}
      stay={t('lowLives.stay')}
      title={ask.lives === 1 ? t('lowLives.title.one', params) : t('lowLives.title.many', params)}
    >
      <p className="settings-warn">{t('lowLives.warning')}</p>
      <p className="settings-note">
        {t('lowLives.counted', {
          at: new Date(ask.at).toLocaleString(),
          floor: ask.floor
        })}
      </p>
    </AskPrompt>
  );
}

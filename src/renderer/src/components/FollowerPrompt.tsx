import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import AskPrompt from './AskPrompt';
import Icon from './Icon';
import { dialogCaret, handCaretBack, keepFocus } from '../lib/focus';
import type { FollowerQuestions } from '../lib/followerAsk';
import { t } from '../lib/i18n';
import type { ProfileSummary } from '@shared/ipc';

export interface FollowerPromptProps {
  questions: Pick<FollowerQuestions, 'asked' | 'answer' | 'subscribe'>;
  profiles: readonly Pick<ProfileSummary, 'id' | 'name'>[];
  returnFocus(): void;
}

/**
 * A loop or a route was started on a character that follows a party leader,
 * and nothing has moved yet (`lib/followerAsk.ts`).
 */
export default function FollowerPrompt({
  questions,
  profiles,
  returnFocus
}: FollowerPromptProps): React.JSX.Element | null {
  const asked = useSyncExternalStore(questions.subscribe, questions.asked);
  const open = asked !== null;
  /** The control of a dialog the question was drawn over: the route panel's, a trip's. */
  const opener = useRef<HTMLElement | null>(null);
  // Before `AskPrompt` takes the caret, which it does after paint.
  useLayoutEffect(() => {
    if (open) opener.current = dialogCaret();
  }, [open]);

  if (asked === null) return null;

  const name = profiles.find((profile) => profile.id === asked.session)?.name ?? asked.session;
  const { leader } = asked;
  const answer = (goes: boolean): void => {
    questions.answer(goes);
    // Another character's question keeps the caret.
    if (questions.asked() === null) handCaretBack(opener.current, returnFocus);
  };
  return (
    <AskPrompt
      actions={
        <button onClick={() => answer(true)} onMouseDown={keepFocus} type="button">
          {t('movement.followerGo')}
        </button>
      }
      id="follower-prompt"
      onStay={() => answer(false)}
      question={asked}
      stay={t('movement.followerStay')}
      title={t('movement.followerTitle', { name, leader })}
    >
      <p className="settings-warn follower-warning">
        <Icon name="users" size={22} />
        <span>{t('movement.followerWarning', { name, leader })}</span>
      </p>
    </AskPrompt>
  );
}

/**
 * Chat's composer: the talk channels as chips, a field and a send button. The
 * line is composed for the chosen channel (`compose`, so a line that already
 * names a channel is sent as typed). The dock owns its draft, so a keystroke
 * redraws this and nothing else. Commands are typed in Watch's typing sheet.
 */
import { memo, useCallback, useState, type FormEvent } from 'react';

import { compose, TALK_CHANNELS, talkChannel, type TalkChannel } from '@shared/talk';
import { t } from '../../lib/i18n';

export interface PhoneDockProps {
  /** One command line, without its carriage return. */
  send(line: string): void;
}

function PhoneDock({ send }: PhoneDockProps) {
  const [draft, setDraft] = useState('');
  const [channel, setChannel] = useState<TalkChannel>(() => talkChannel(null));
  const submit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const said = compose(draft, channel);
      if (said === null) return;
      if (said.command !== null) send(said.command);
      setChannel(said.channel);
      setDraft('');
    },
    [draft, channel, send]
  );
  return (
    <form className="phone-dock" onSubmit={submit}>
      <div className="phone-chips" role="group" aria-label={t('phone.dock.channelsAria')}>
        {TALK_CHANNELS.map((one) => (
          <button
            aria-pressed={one.word === channel.word}
            key={one.word}
            // Not blur-then-click: a chip tapped must not close the keyboard.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setChannel(one)}
            type="button"
          >
            {one.label}
          </button>
        ))}
      </div>
      <div className="phone-capsule phone-glass">
        <input
          aria-label={t('phone.dock.fieldAria')}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          enterKeyHint="send"
          onChange={(event) => setDraft(event.target.value)}
          placeholder={channel.label}
          spellCheck={false}
          value={draft}
        />
        <button aria-label={t('phone.dock.send')} className="phone-send" type="submit">
          ➤
        </button>
      </div>
    </form>
  );
}

export default memo(PhoneDock);

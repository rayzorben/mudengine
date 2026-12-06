/**
 * The Watch page, where the phone opens: the room's picture with the
 * character in it, the vitals, the walk or loop under way with its Stop, then
 * what happened (Story) or the server's own text (Terminal). Typing is one
 * button beside the two, which opens the typing sheet; nothing on the page
 * itself sends a command.
 */
import { memo, useCallback, useState, type ReactNode } from 'react';

import type { CharacterState } from '@shared/character';
import type { VitalsUiConfig } from '@shared/config';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { StreamLine } from '@shared/types';
import { t } from '../../lib/i18n';
import { WATCH_FACES, type PhoneActivity, type WatchFace } from '../../lib/phone';
import type { StoryEntry } from '../../lib/phoneStory';
import PhoneHero from './PhoneHero';
import PhoneLoopCard, { type LoopFacts } from './PhoneLoopCard';
import PhoneStory from './PhoneStory';
import PhoneTerminal from './PhoneTerminal';
import PhoneTyping from './PhoneTyping';
import PhoneVitals from './PhoneVitals';

export interface PhoneWatchProps {
  api: Pick<IpcApi, 'portrait' | 'onPortrait'>;
  session: SessionId;
  character: CharacterState;
  art: string | null;
  activity: PhoneActivity;
  auto: boolean;
  bands: VitalsUiConfig;
  /** What the running loop's card is drawn from. */
  loop: LoopFacts;
  /** The walk under way, with its Stop (`PhoneWalkCard`). */
  walk: ReactNode;
  story: readonly StoryEntry[];
  lines: readonly StreamLine[];
  /** Whether a touch keyboard is up: the banner and the loop give way to the text. */
  keyboard: boolean;
  send(line: string): void;
  onPick(): void;
}

const FACE_LABEL: Record<WatchFace, string> = {
  story: t('phone.watch.story'),
  terminal: t('phone.watch.terminal')
};

function PhoneWatch({
  api,
  session,
  character,
  art,
  activity,
  auto,
  bands,
  loop,
  walk,
  story,
  lines,
  keyboard,
  send,
  onPick
}: PhoneWatchProps) {
  const [face, setFace] = useState<WatchFace>('story');
  const [typing, setTyping] = useState(false);
  const closeTyping = useCallback(() => setTyping(false), []);
  return (
    <div className="phone-watch" data-face={face}>
      {!keyboard && (
        <PhoneHero
          activity={activity}
          api={api}
          art={art}
          auto={auto}
          character={character}
          onPick={onPick}
          session={session}
          short={face === 'terminal'}
        />
      )}
      <PhoneVitals bands={bands} character={character} />
      {!keyboard && face === 'story' && walk}
      {!keyboard && face === 'story' && <PhoneLoopCard {...loop} art={null} />}
      <div className="phone-faces" role="group" aria-label={t('phone.watch.facesAria')}>
        {WATCH_FACES.map((one) => (
          <button aria-pressed={one === face} key={one} onClick={() => setFace(one)} type="button">
            {FACE_LABEL[one]}
          </button>
        ))}
        <button
          aria-expanded={typing}
          aria-label={t('phone.watch.type')}
          className="phone-type"
          onClick={() => setTyping(true)}
          type="button"
        >
          ⌨
        </button>
      </div>
      {face === 'story' ? <PhoneStory story={story} /> : <PhoneTerminal lines={lines} />}
      <PhoneTyping onClose={closeTyping} open={typing} send={send} />
    </div>
  );
}

export default memo(PhoneWatch);

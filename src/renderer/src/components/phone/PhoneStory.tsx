/**
 * Watch's story face: what happened, newest first, each line the server's own
 * sentence under an icon and colour for its kind, with the damage, experience
 * or coins it carried and the time. See `lib/phoneStory.ts` for what counts.
 */
import { memo } from 'react';

import { clockOf } from '@shared/values';
import { t } from '../../lib/i18n';
import type { StoryEntry, StoryKind } from '../../lib/phoneStory';
import { compact } from '../../lib/rates';

/** One glyph per kind; drawn, so it stays in code. */
const GLYPH: Record<StoryKind, string> = {
  struck: '⚔',
  kill: '☠',
  exp: '★',
  coins: '¤',
  item: '✚',
  room: '➜',
  arrive: '◉',
  rest: '☾',
  level: '▲',
  death: '✝'
};

function amountOf(entry: StoryEntry): string | null {
  if (entry.amount === null) return null;
  switch (entry.kind) {
    case 'struck':
      return `−${entry.amount}`;
    case 'exp':
      return `+${compact(entry.amount)}`;
    case 'coins':
      return `+${entry.amount}`;
    case 'kill':
    case 'item':
    case 'room':
    case 'arrive':
    case 'rest':
    case 'level':
    case 'death':
      return null;
    default: {
      const never: never = entry.kind;
      return never;
    }
  }
}

function PhoneStory({ story }: { story: readonly StoryEntry[] }) {
  return (
    <ol aria-label={t('phone.story.aria')} className="phone-story">
      {story.length === 0 && <li className="phone-quiet">{t('phone.story.empty')}</li>}
      {story.map((entry) => {
        const amount = amountOf(entry);
        return (
          <li data-kind={entry.kind} key={entry.seq}>
            <span aria-hidden="true" className="phone-story-icon">
              {GLYPH[entry.kind]}
            </span>
            <span className="phone-story-text">{entry.text}</span>
            {amount === null ? <time>{clockOf(entry.at)}</time> : <b>{amount}</b>}
          </li>
        );
      })}
    </ol>
  );
}

export default memo(PhoneStory);

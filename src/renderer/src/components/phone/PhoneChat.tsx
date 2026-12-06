/**
 * The Chat page: what was said, newest at the bottom, under a row of channel
 * filters. Each line has the speaker's picture (their race and class, when
 * the client has seen them), name and channel, then the words the server
 * printed. A party member's `{STR=160,…}` reply is drawn as a grid of its
 * figures. A line this character sent shows the words its receipt was bound
 * to and who it went to (`saidOf`); a line with no words is printed quietly,
 * as the server sent it. Sending is the dock's.
 */
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Block } from '@shared/blocks';
import { isOwnName, recordOf, type PlayerRegistry } from '@shared/players';
import { NO_PORTRAIT } from '@shared/portrait';
import { saidOf } from '@shared/talk';
import { forYou } from '../../lib/gameTalk';
import { t } from '../../lib/i18n';
import { CHAT_FILTERS, filterOf, inFilter, statPairs, type ChatFilter } from '../../lib/phone';
import { PictureBadge } from '../CharacterBadge';

const FILTER_LABEL: Record<ChatFilter, string> = {
  all: t('phone.chat.filter.all'),
  telepath: t('phone.chat.filter.telepath'),
  gossip: t('phone.chat.filter.gossip'),
  broadcast: t('phone.chat.filter.broadcast'),
  gang: t('phone.chat.filter.gang'),
  auction: t('phone.chat.filter.auction'),
  room: t('phone.chat.filter.room')
};

const Said = memo(function Said({
  block,
  self,
  players
}: {
  block: Block;
  self: string | null;
  players: PlayerRegistry;
}) {
  const said = saidOf(block);
  const pairs = useMemo(() => (said === null ? null : statPairs(said)), [said]);
  const named = block.groups['player'] ?? null;
  // A line with no words is a presence line or a receipt the client could not bind: as printed.
  if (said === null)
    return (
      <li className="phone-said" data-quiet="true">
        {block.text}
      </li>
    );
  // A receipt bound to what this character sent names the other end as `player`.
  const sent = block.groups['sent'] !== undefined;
  const speaker = sent ? self : named;
  const record = speaker === null ? null : recordOf(players, speaker);
  return (
    <li
      className="phone-said"
      data-channel={block.type}
      data-for-you={forYou(block, self) ? 'true' : undefined}
      data-mine={sent || isOwnName(self, named ?? '') ? 'true' : undefined}
    >
      <PictureBadge
        className={record?.className ?? null}
        name={speaker ?? '?'}
        portrait={NO_PORTRAIT}
        race={record?.race ?? null}
      />
      <div>
        <span className="phone-said-head">
          {sent && named !== null ? (
            <b>{t('phone.chat.to', { name: named })}</b>
          ) : (
            speaker !== null && <b>{speaker}</b>
          )}
          <small>{FILTER_LABEL[filterOf(block.type)]}</small>
        </span>
        {pairs === null ? (
          <p>{said}</p>
        ) : (
          <dl className="phone-pairs">
            {pairs.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </li>
  );
});

function PhoneChat({
  talk,
  self,
  players
}: {
  talk: readonly Block[];
  self: string | null;
  players: PlayerRegistry;
}) {
  const [filter, setFilter] = useState<ChatFilter>('all');
  const said = useMemo(
    () => talk.filter((block) => block.domain === 'conversation' && inFilter(block.type, filter)),
    [talk, filter]
  );
  const end = useRef<HTMLLIElement>(null);
  // Braced: Chrome 150 returns a Promise from scrollIntoView, and React calls what an effect returns.
  useLayoutEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [said]);
  return (
    <div className="phone-chat-page">
      <div aria-label={t('phone.chat.filterAria')} className="phone-filters" role="group">
        {CHAT_FILTERS.map((one) => (
          <button
            aria-pressed={one === filter}
            key={one}
            onClick={() => setFilter(one)}
            type="button"
          >
            {FILTER_LABEL[one]}
          </button>
        ))}
      </div>
      <ol aria-label={t('phone.chat.aria')} className="phone-chat" role="log">
        {said.length === 0 && <li className="phone-quiet">{t('phone.chat.empty')}</li>}
        {said.map((block) => (
          <Said block={block} key={block.seq} players={players} self={self} />
        ))}
        <li aria-hidden="true" ref={end} />
      </ol>
    </div>
  );
}

export default memo(PhoneChat);

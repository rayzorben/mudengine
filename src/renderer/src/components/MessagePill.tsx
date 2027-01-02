import { memo, useEffect, useRef, useState } from 'react';

import Icon, { type IconName } from './Icon';
import { useNow } from '../hooks/useNow';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import { PILL_LEFT, type Pill, type PillLook } from '@shared/pills';

const GLYPH: Record<PillLook, IconName> = {
  trouble: 'alertTriangle',
  hold: 'pause',
  wait: 'stopwatch',
  rest: 'moon',
  search: 'search',
  heal: 'heart',
  attack: 'sword',
  gear: 'shirt'
};

/** The short text, with its countdown filled in where it has one. */
function Short({ pill }: { pill: Pill }) {
  const counts = pill.until !== null && pill.text.includes(PILL_LEFT);
  const now = useNow({ ticking: counts });
  if (!counts || pill.until === null) return <>{pill.text}</>;
  const left = Math.max(0, Math.ceil((pill.until - now) / 1000));
  return <>{pill.text.replace(PILL_LEFT, String(left))}</>;
}

/**
 * The messages that are still true, over the console's corner. One said for
 * the first time in a while opens in full, then closes to its short version;
 * pointing at it or tapping it opens it again. With several up, the most
 * urgent is shown and opening it lists them all. See `mudengine-ui` › *A
 * message that is still true is a pill*.
 */
function MessagePill({ pills }: { pills: readonly Pill[] }) {
  const [announced, setAnnounced] = useState(false);
  const [pointed, setPointed] = useState(false);
  const [pressed, setPressed] = useState(false);
  /** The last ones up, drawn while they leave. */
  const [last, setLast] = useState<readonly Pill[]>(pills);
  const opened = useRef(0);

  const newest = pills.reduce((id, pill) => (pill.opens ? Math.max(id, pill.id) : id), 0);
  useEffect(() => {
    if (newest <= opened.current) return;
    opened.current = newest;
    setAnnounced(true);
  }, [newest]);
  useEffect(() => {
    if (!announced) return;
    const handle = window.setTimeout(() => setAnnounced(false), tuning().pillOpenMs);
    return () => window.clearTimeout(handle);
  }, [announced, newest]);

  useEffect(() => {
    if (pills.length > 0) setLast(pills);
    else {
      setPointed(false);
      setPressed(false);
      setAnnounced(false);
    }
  }, [pills]);

  const leaving = pills.length === 0;
  const drawn = leaving ? last : pills;
  const top = drawn[0];
  if (top === undefined) return null;
  const open = !leaving && (announced || pointed || pressed);

  return (
    <button
      aria-expanded={open}
      aria-hidden={leaving}
      className="message-pill"
      data-leaving={leaving ? 'true' : 'false'}
      data-look={top.look}
      onAnimationEnd={() => {
        if (leaving) setLast([]);
      }}
      onClick={() => setPressed((was) => !was)}
      onMouseDown={keepFocus}
      onPointerEnter={(event) => setPointed(event.pointerType === 'mouse')}
      onPointerLeave={() => setPointed(false)}
      tabIndex={-1}
      type="button"
    >
      <Icon name={GLYPH[top.look]} size={12} />
      <span className="message-pill-words">
        {open ? (
          drawn.map((pill) => <span key={pill.topic}>{pill.full}</span>)
        ) : (
          <span>
            <Short pill={top} />
            {drawn.length > 1 && ` ${t('pills.more', { count: drawn.length - 1 })}`}
          </span>
        )}
      </span>
    </button>
  );
}

export default memo(MessagePill);

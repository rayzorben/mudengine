import { memo, useEffect, useRef, useState, type ReactNode } from 'react';

import Icon, { type IconName } from './Icon';
import { useNow } from '../hooks/useNow';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { readMs, type DrawnPill } from '../lib/saidPills';
import { PILL_LEFT, type PillLook } from '@shared/pills';

const GLYPH: Record<PillLook, IconName> = {
  trouble: 'alertTriangle',
  hold: 'pause',
  wait: 'stopwatch',
  rest: 'moon',
  search: 'search',
  heal: 'heart',
  attack: 'sword',
  gear: 'shirt',
  note: 'info'
};

/** The short text, with its countdown filled in where it has one. */
function Short({ pill }: { pill: DrawnPill }) {
  const counts = pill.until !== null && pill.text.includes(PILL_LEFT);
  const now = useNow({ ticking: counts });
  if (!counts || pill.until === null) return <>{pill.text}</>;
  const left = Math.max(0, Math.ceil((pill.until - now) / 1000));
  return <>{pill.text.replace(PILL_LEFT, String(left))}</>;
}

/** One message on its own ground. */
function Row({ look, children }: { look: PillLook; children: ReactNode }) {
  return (
    <span className="message-pill-row" data-look={look}>
      <Icon name={GLYPH[look]} size={12} />
      {children}
    </span>
  );
}

/**
 * Every message the client says, over the console's corner. One said for the
 * first time in a while opens in full, then closes to its short version. With
 * several up, the most urgent is shown; pointing at it or tapping it lists
 * them all, and a second click puts away the ones said once. See
 * `mudengine-ui` › *Every message the client says is a pill*.
 */
function MessagePill({ pills, onPutAway }: { pills: readonly DrawnPill[]; onPutAway(): void }) {
  /** The messages open because they are new, by key. */
  const [fresh, setFresh] = useState<readonly string[]>([]);
  const [pointed, setPointed] = useState(false);
  const [pressed, setPressed] = useState(false);
  /** The last ones up, drawn while they leave. */
  const [last, setLast] = useState<readonly DrawnPill[]>(pills);
  const known = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (pills.length === 0) {
      setPointed(false);
      setPressed(false);
      setFresh([]);
      return;
    }
    setLast(pills);
    const opening = pills.filter((pill) => pill.opens && !known.current.has(pill.key));
    known.current = new Set(pills.map((pill) => pill.key));
    if (opening.length > 0) setFresh((open) => [...open, ...opening.map((pill) => pill.key)]);
  }, [pills]);

  const leaving = pills.length === 0;
  const drawn = leaving ? last : pills;
  const news = leaving ? [] : drawn.filter((pill) => fresh.includes(pill.key));
  const openMs = Math.max(0, ...news.map((pill) => readMs(pill.full)));
  useEffect(() => {
    if (fresh.length === 0) return;
    const handle = window.setTimeout(() => setFresh([]), openMs);
    return () => window.clearTimeout(handle);
  }, [fresh, openMs]);

  const all = !leaving && (pointed || pressed);
  const open = all ? drawn : news;
  const top = open[0] ?? drawn[0];
  if (top === undefined) return null;

  return (
    <button
      aria-expanded={open.length > 0}
      aria-hidden={leaving}
      className="message-pill"
      data-leaving={leaving ? 'true' : 'false'}
      onAnimationEnd={() => {
        if (leaving) setLast([]);
      }}
      onClick={() => {
        if (pressed) onPutAway();
        setPressed(!pressed);
      }}
      onMouseDown={keepFocus}
      onPointerEnter={(event) => setPointed(event.pointerType === 'mouse')}
      onPointerLeave={() => setPointed(false)}
      tabIndex={-1}
      type="button"
    >
      {open.length > 0 ? (
        open.map((pill) => (
          <Row key={pill.key} look={pill.look}>
            <span className="message-pill-full">{pill.full}</span>
          </Row>
        ))
      ) : (
        <Row look={top.look}>
          <span className="message-pill-short">
            <Short pill={top} />
          </span>
          {drawn.length > 1 && <span>{t('pills.more', { count: drawn.length - 1 })}</span>}
        </Row>
      )}
    </button>
  );
}

export default memo(MessagePill);
